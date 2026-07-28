#!/usr/bin/env node
/**
 * optimize-frames.js
 *
 * Build-time only. Reads the original JPG sequence from `assect/` (the source
 * of truth, never modified) and writes derivatives to `public/frames/`:
 *
 *   public/frames/{format}/{width}/frame-001.{ext}
 *
 * Idempotent: an output that already exists is skipped unless --force is given,
 * so wiring this into `npm run build` costs ~nothing on a warm tree.
 *
 * Usage:
 *   node scripts/optimize-frames.js
 *   node scripts/optimize-frames.js --force
 */

import sharp from 'sharp';
import { readdir, mkdir, stat, writeFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, basename } from 'node:path';
import { cpus } from 'node:os';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SRC_DIR = join(ROOT, 'assect');

/**
 * THE single definition of the frame path version.
 *
 * Frames are served `Cache-Control: immutable` for a year, and their filenames
 * are not content-hashed — so re-exporting the sequence in place would leave
 * every returning visitor pinned to the old bytes until 2027. Bumping this to
 * 'v2' changes every URL at once, which is the cheap, reliable cache bust.
 *
 * It reaches the runtime through src/generated/frames.json (imported by
 * main.js) and reaches index.html through vite.config.js, which exports it as
 * VITE_FRAMES_VERSION for the `%VITE_FRAMES_VERSION%` placeholder. Nothing
 * hardcodes it a second time.
 */
export const FRAMES_VERSION = 'v1';

const OUT_DIR = join(ROOT, 'public', 'frames', FRAMES_VERSION);

/**
 * AVIF quality note: 55 was verified against frames 1/60/120/180/240 by
 * amplifying |source - decoded| 24x and looking for contour structure in the
 * dark background. There is none — all residual error sits on subject edges and
 * high-frequency detail. Mean error across dark pixels (luma < 40) is
 * 0.18-0.25/255, well under a perceptible step. Raising it was not necessary.
 */
const FORMATS = [
  { format: 'avif', ext: 'avif', options: { quality: 55, effort: 4 } },
  { format: 'webp', ext: 'webp', options: { quality: 72, effort: 5 } },
  { format: 'jpg', ext: 'jpg', options: { quality: 78, mozjpeg: true, progressive: true } },
];

/**
 * The sequence is a black-and-white portrait. Measured on the source: mean
 * saturation 0.24/255, max 6/255 — i.e. the only "colour" present is JPEG
 * chroma noise. Dropping to a single channel is therefore invisible, and it
 * removes two whole planes from every encode. Worth ~4% on AVIF and much more
 * on JPEG, for zero perceptual cost.
 */
const MONOCHROME = true;

/** 1280 = desktop, 720 = the same viewport/saveData bucket used for frame skipping. */
const WIDTHS = [1280, 720];

/**
 * Lossless de-duplication.
 *
 * The source was resampled up from a lower frame count: every 5th frame is a
 * byte-identical copy of the one before it. Measured across all 239 consecutive
 * pairs (greyscale, downscaled to 320px so the metric tracks subject motion
 * rather than JPEG noise), 46 pairs have a mean absolute difference of exactly
 * 0.000 and two more sit below 0.35 — 48 frames, on a perfect period of 5.
 *
 * Rather than hard-code that pattern, each frame is compared against the last
 * frame we KEPT and dropped if it is indistinguishable. That generalises to a
 * replacement sequence, and comparing against the last kept frame (not the
 * immediately preceding one) means a long static run collapses to one frame
 * instead of leaking every other frame through.
 */
const DEDUPE = true;
const DEDUPE_MAD = 0.35; // 0-255 scale; 0.35 is comfortably below perceptible
const DEDUPE_ANALYSIS_WIDTH = 320;

const force = process.argv.includes('--force');

/* ----------------------------------------------------------------- helpers */

const bytes = (n) => {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
};

async function dirSize(dir) {
  if (!existsSync(dir)) return 0;
  let total = 0;
  const walk = async (d) => {
    for (const entry of await readdir(d, { withFileTypes: true })) {
      const p = join(d, entry.name);
      if (entry.isDirectory()) await walk(p);
      else total += (await stat(p)).size;
    }
  };
  await walk(dir);
  return total;
}

/** Bounded-concurrency map. sharp threads internally, so we stay near core count. */
async function pool(items, limit, worker) {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const i = cursor;
      cursor += 1;
      await worker(items[i], i);
    }
  });
  await Promise.all(runners);
}

/** Greyscale raw bytes at analysis width, for the duplicate comparison. */
async function analysisBuffer(file) {
  return sharp(file).resize({ width: DEDUPE_ANALYSIS_WIDTH }).greyscale().raw().toBuffer();
}

function meanAbsDiff(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

/** Returns the subset of `files` worth encoding, in order. */
async function dedupe(files) {
  const kept = [files[0]];
  const dropped = [];
  let reference = await analysisBuffer(files[0]);

  for (let i = 1; i < files.length; i += 1) {
    const buf = await analysisBuffer(files[i]);
    if (meanAbsDiff(reference, buf) < DEDUPE_MAD) {
      dropped.push(files[i]);
      continue; // reference deliberately unchanged
    }
    kept.push(files[i]);
    reference = buf;
  }
  return { kept, dropped };
}

/**
 * Remove outputs left over from a longer previous run. Without this, shrinking
 * 240 -> 192 would leave frame-193..240 on disk and in dist/, and the old files
 * would be served for any index the new manifest no longer covers.
 */
async function pruneStale(count) {
  let removed = 0;
  for (const { format, ext } of FORMATS) {
    for (const width of WIDTHS) {
      const dir = join(OUT_DIR, format, String(width));
      if (!existsSync(dir)) continue;
      for (const name of await readdir(dir)) {
        const m = name.match(/^frame-(\d+)\./);
        if (!m) continue;
        if (Number(m[1]) > count || !name.endsWith(`.${ext}`)) {
          await rm(join(dir, name));
          removed += 1;
        }
      }
    }
  }
  return removed;
}

/* -------------------------------------------------------------------- main */

async function main() {
  if (!existsSync(SRC_DIR)) {
    console.error(`[frames] source folder not found: ${SRC_DIR}`);
    process.exit(1);
  }

  const files = (await readdir(SRC_DIR))
    .filter((f) => /^ezgif-frame-\d+\.jpe?g$/i.test(f))
    .sort();

  if (!files.length) {
    console.error(`[frames] no ezgif-frame-*.jpg found in ${SRC_DIR}`);
    process.exit(1);
  }

  // Measure the source once, before anything is written.
  let sourceBytes = 0;
  for (const f of files) sourceBytes += (await stat(join(SRC_DIR, f))).size;

  console.log(`[frames] ${files.length} source frames, ${bytes(sourceBytes)}`);
  console.log(`[frames] targets: ${FORMATS.map((f) => f.format).join(', ')} x ${WIDTHS.join('w, ')}w${force ? '  (--force)' : ''}`);

  let kept = files;
  let dropped = [];
  if (DEDUPE) {
    process.stdout.write('[frames] scanning for duplicate frames...\r');
    ({ kept, dropped } = await dedupe(files.map((f) => join(SRC_DIR, f))));
    kept = kept.map((p) => basename(p));
    dropped = dropped.map((p) => basename(p));
    const nums = dropped.map((f) => Number(f.match(/(\d+)\.jpe?g$/i)[1]));
    console.log(
      `[frames] de-duplicated: ${files.length} -> ${kept.length} ` +
      `(${dropped.length} identical frames dropped, MAD < ${DEDUPE_MAD})`
    );
    if (nums.length) {
      const gaps = [...new Set(nums.slice(1).map((n, i) => n - nums[i]))];
      console.log(`[frames]   dropped source frames: ${nums[0]}..${nums[nums.length - 1]}` +
        (gaps.length === 1 ? `, every ${gaps[0]}` : ` (${nums.length} frames)`));
    }
  }

  // Create the full directory tree up front so workers never race on mkdir.
  for (const { format } of FORMATS) {
    for (const width of WIDTHS) {
      await mkdir(join(OUT_DIR, format, String(width)), { recursive: true });
    }
  }

  const pruned = await pruneStale(kept.length);
  if (pruned) console.log(`[frames] pruned ${pruned} stale output files from a previous run`);

  /* One job per (kept frame, format, width).
     Outputs are renumbered 001..N contiguously, so the runtime stays a plain
     index -> URL map and never needs to know which source frames vanished. */
  const jobs = [];
  kept.forEach((file, i) => {
    const num = String(i + 1).padStart(3, '0');
    for (const spec of FORMATS) {
      for (const width of WIDTHS) {
        jobs.push({
          input: join(SRC_DIR, file),
          output: join(OUT_DIR, spec.format, String(width), `frame-${num}.${spec.ext}`),
          spec,
          width,
        });
      }
    }
  });

  let written = 0;
  let skipped = 0;
  let failed = 0;
  let done = 0;

  const concurrency = Math.max(2, Math.min(8, cpus().length - 2));

  await pool(jobs, concurrency, async (job) => {
    done += 1;

    if (!force && existsSync(job.output)) {
      skipped += 1;
      return;
    }

    try {
      let pipeline = sharp(job.input).resize({
        width: job.width,
        // Never upscale: a 1280w source asked for at 1280w passes through.
        withoutEnlargement: true,
        kernel: 'lanczos3',
      });

      if (MONOCHROME) pipeline = pipeline.greyscale();

      const encoder = job.spec.format === 'jpg' ? 'jpeg' : job.spec.format;
      const buf = await pipeline[encoder](job.spec.options).toBuffer();
      await writeFile(job.output, buf);
      written += 1;
    } catch (err) {
      failed += 1;
      console.error(`[frames] FAILED ${job.output}: ${err.message}`);
    }

    if (done % 200 === 0) {
      process.stdout.write(`[frames] ${done}/${jobs.length}\r`);
    }
  });

  const outBytes = await dirSize(OUT_DIR);

  /* ------------------------------------------------------------- manifest */

  /* Written into src/ rather than public/ so the runtime imports it at build
     time — the frame count reaches main.js with no extra request, and there is
     no hand-maintained constant to fall out of sync when the sequence changes. */
  await mkdir(join(ROOT, 'src', 'generated'), { recursive: true });
  await writeFile(
    join(ROOT, 'src', 'generated', 'frames.json'),
    `${JSON.stringify({
      version: FRAMES_VERSION,
      count: kept.length,
      sourceCount: files.length,
      droppedAsDuplicate: dropped.length,
      widths: WIDTHS,
      formats: FORMATS.map((f) => f.format),
      pathTemplate: `/frames/${FRAMES_VERSION}/{format}/{width}/frame-{nnn}.{ext}`,
    }, null, 2)}\n`
  );

  /* --------------------------------------------------------- size summary */

  // What a single playthrough actually costs: one format, one width, all frames.
  const variantTotals = [];
  for (const { format, ext } of FORMATS) {
    for (const width of WIDTHS) {
      const dir = join(OUT_DIR, format, String(width));
      const size = await dirSize(dir);
      variantTotals.push({ label: `${format} ${width}w`, size, ext });
    }
  }

  console.log(`\n[frames] ${written} written, ${skipped} skipped, ${failed} failed\n`);
  console.log(`  BEFORE  original JPG sequence    ${bytes(sourceBytes).padStart(10)}  (${files.length} frames)`);
  console.log(`  AFTER   per-variant totals, ${kept.length} frames (what one client downloads):`);
  for (const v of variantTotals) {
    const pct = ((v.size / sourceBytes) * 100).toFixed(0);
    console.log(`            ${v.label.padEnd(12)} ${bytes(v.size).padStart(10)}   ${String(pct).padStart(3)}% of source`);
  }
  console.log(`\n  Total on disk (all 6 variants):  ${bytes(outBytes)}`);
  console.log('  Note: a client downloads exactly ONE variant. The disk total is');
  console.log('  build output, not payload.');

  if (failed) process.exit(1);
}

main().catch((err) => {
  console.error('[frames] fatal:', err);
  process.exit(1);
});
