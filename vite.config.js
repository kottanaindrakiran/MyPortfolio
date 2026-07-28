import { defineConfig } from 'vite';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const MANIFEST = fileURLToPath(new URL('./src/generated/frames.json', import.meta.url));

/**
 * The frame version originates in scripts/optimize-frames.js and travels here
 * through the generated manifest. Exposing it as VITE_FRAMES_VERSION lets
 * index.html use `%VITE_FRAMES_VERSION%` in its preload hints, so the version
 * lives in exactly one place rather than being repeated in markup.
 *
 * Read at config load, which is after `npm run frames` has run (build is
 * `npm run frames && vite build`). The fallback only matters if someone runs
 * vite directly on a tree that has never been through the pipeline.
 */
function readFramesVersion() {
  try {
    return JSON.parse(readFileSync(MANIFEST, 'utf8')).version || 'v1';
  } catch {
    return 'v1';
  }
}

const FRAMES_VERSION = readFramesVersion();
process.env.VITE_FRAMES_VERSION = FRAMES_VERSION;

const FRAMES_OUT = fileURLToPath(
  new URL(`./public/frames/${FRAMES_VERSION}`, import.meta.url)
);

/**
 * `assect/` is a build-time source only: scripts/optimize-frames.js reads it and
 * writes the AVIF/WebP/JPG derivatives into public/frames/<version>/, which is
 * what the runtime actually fetches. The originals are deliberately NOT copied
 * into dist/ — shipping them would add 3.6MB that no client ever requests.
 *
 * This guard exists because `npm run build` runs the pipeline first; if that
 * silently produced nothing, the site would deploy with no frames at all.
 */
function assertFramesBuilt() {
  return {
    name: 'assert-frames-built',
    apply: 'build',
    buildStart() {
      if (!existsSync(FRAMES_OUT)) {
        this.error(
          `public/frames/${FRAMES_VERSION}/ is missing. Run \`npm run frames\` ` +
          'before building (npm run build does this for you).'
        );
      }
    },
  };
}

/**
 * Inlines the built stylesheet into index.html and drops the separate file.
 *
 * It was the page's only render-blocking resource: ~4.6 KB gzipped, but a whole
 * extra round trip before first paint, which Lighthouse measured at ~165ms on a
 * 150ms-RTT mobile connection. Inlining trades a cacheable file for a faster
 * first render — the right way round here, where most visits are first visits
 * and index.html is served no-cache anyway.
 */
function inlineCriticalCss() {
  return {
    name: 'inline-critical-css',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const html = bundle['index.html'];
      if (!html) return;

      for (const [name, asset] of Object.entries(bundle)) {
        if (asset.type !== 'asset' || !name.endsWith('.css')) continue;
        const linkTag = new RegExp(`<link[^>]+href="[^"]*${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*>`);
        if (!linkTag.test(html.source)) continue;
        html.source = html.source.replace(linkTag, `<style>${asset.source}</style>`);
        delete bundle[name];
      }
    },
  };
}

export default defineConfig({
  base: '/',
  plugins: [assertFramesBuilt(), inlineCriticalCss()],
  build: {
    target: 'es2020',
    assetsInlineLimit: 0,
  },
  server: {
    host: true,
  },
});
