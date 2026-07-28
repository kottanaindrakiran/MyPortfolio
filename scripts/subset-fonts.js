#!/usr/bin/env node
/**
 * subset-fonts.js
 *
 * Build-time only. Reads the full self-hosted woff2 files from `fonts-src/`
 * (committed, hand-downloaded, never modified) and writes glyph-subset copies
 * into `public/fonts/`, which is what the site actually serves.
 *
 * The character set is derived from index.html rather than guessed: every text
 * node on the page, plus a fixed safety set for characters JS produces at
 * runtime (the stat count-up writes digits and a thousands separator) and for
 * punctuation that might be added later without anyone remembering to re-run
 * this with different settings.
 *
 * Subsetting can only keep glyphs the SOURCE file already has. The sources are
 * Google's pre-split latin / latin-ext files, so the unicode-range split in
 * style.css stays meaningful and is preserved.
 *
 * Usage: node scripts/subset-fonts.js
 */

import subsetFont from 'subset-font';
import { readFile, writeFile, mkdir, readdir, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SRC_DIR = join(ROOT, 'fonts-src');
const OUT_DIR = join(ROOT, 'public', 'fonts');
const HTML = join(ROOT, 'index.html');

/**
 * Characters that never appear as literal text in index.html but can still be
 * rendered:
 *  - 0-9 and , . : the count-up writes intermediate values via toLocaleString
 *  - full ASCII punctuation: cheap insurance against a content edit that adds a
 *    character nobody thought to re-subset for
 *  - the typographic set the design actually uses (dashes, curly quotes, middot,
 *    multiplication sign, arrows)
 */
const ALWAYS = [
  ' !"#$%&\'()*+,-./0123456789:;<=>?@',
  'ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`',
  'abcdefghijklmnopqrstuvwxyz{|}~',
  ' ·×–—‘’“”…',
  '←↑→↓↗−',
].join('');

const bytes = (n) => (n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`);

/** Strip tags, comments, script/style bodies, then decode the entities we use. */
function textFromHtml(html) {
  let s = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ');

  // Attribute values that surface as visible text or as the accessible name.
  const attrs = [...s.matchAll(/\b(?:content|aria-label|alt|title|download)="([^"]*)"/gi)]
    .map((m) => m[1])
    .join(' ');

  s = `${s.replace(/<[^>]+>/g, ' ')} ${attrs}`;

  const named = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
    mdash: '—', ndash: '–', middot: '·', times: '×',
    rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”',
    rarr: '→', larr: '←', uarr: '↑', darr: '↓',
    nearr: '↗', hellip: '…',
  };
  return s
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&([a-z]+);/gi, (m, n) => named[n.toLowerCase()] ?? m);
}

async function main() {
  if (!existsSync(SRC_DIR)) {
    console.error(`[fonts] source folder not found: ${SRC_DIR}`);
    process.exit(1);
  }

  const html = await readFile(HTML, 'utf8');
  const used = new Set([...textFromHtml(html), ...ALWAYS].filter((c) => c.codePointAt(0) > 31));
  const charset = [...used].sort().join('');

  console.log(`[fonts] ${used.size} distinct characters in use`);

  await mkdir(OUT_DIR, { recursive: true });

  const files = (await readdir(SRC_DIR)).filter((f) => f.endsWith('.woff2'));
  let before = 0;
  let after = 0;

  for (const file of files) {
    const src = await readFile(join(SRC_DIR, file));
    const srcSize = (await stat(join(SRC_DIR, file))).size;
    before += srcSize;

    try {
      const out = await subsetFont(src, charset, { targetFormat: 'woff2' });
      await writeFile(join(OUT_DIR, file), out);
      after += out.length;
      const cut = ((1 - out.length / srcSize) * 100).toFixed(0);
      console.log(`  ${file.padEnd(34)} ${bytes(srcSize).padStart(9)} -> ${bytes(out.length).padStart(9)}   -${cut}%`);
    } catch (err) {
      // A source whose coverage does not intersect the charset at all can throw.
      // Copying it through unchanged is the safe outcome: worst case we ship the
      // original rather than breaking the @font-face it backs.
      await writeFile(join(OUT_DIR, file), src);
      after += srcSize;
      console.warn(`  ${file.padEnd(34)} subset failed (${err.message.slice(0, 50)}), copied as-is`);
    }
  }

  console.log(`\n[fonts] total ${bytes(before)} -> ${bytes(after)}  (-${((1 - after / before) * 100).toFixed(0)}%)`);
}

main().catch((err) => {
  console.error('[fonts] fatal:', err);
  process.exit(1);
});
