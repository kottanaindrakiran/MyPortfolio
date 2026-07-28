# Kottana Indra Kiran — Portfolio

Single-page, scroll-driven portfolio. Vanilla HTML/CSS/JS with Vite. The hero is a
240-frame image sequence rendered to one `<canvas>`, driven by scroll.

---

## Run it

**Fresh clone:**

```bash
npm install
npm run frames     # generates public/frames/v1/  (a few minutes, first time only)
npm run build      # runs the whole asset pipeline, then vite build -> dist/
```

`npm run build` already runs `npm run assets` (frames + fonts + OG image) first,
so the explicit `npm run frames` above is only useful if you want the slow step
out of the way before an otherwise quick build. A fresh clone with no generated
assets can go straight to `npm run build`.

| script | what it does |
|---|---|
| `npm run dev` | dev server on http://localhost:5173 |
| `npm run frames` | `assect/*.jpg` -> `public/frames/v1/` — **idempotent**, skips existing |
| `npm run frames:force` | same, but re-encodes everything |
| `npm run fonts` | subsets `fonts-src/*.woff2` -> `public/fonts/` |
| `npm run og` | regenerates `public/og-image.jpg` (1200x630) |
| `npm run assets` | all three of the above |
| `npm run build` | `assets` + `vite build` -> `dist/` |
| `npm run preview` | serve the production build locally |

Node 18+. Everything under `public/frames/`, `public/fonts/`,
`public/og-image.jpg` and `src/generated/` is **generated and gitignored** — a
clone contains the sources (`assect/`, `fonts-src/`) and rebuilds the rest.

**Deployment note:** `vite.config.js` uses `base: '/'`, so the site expects to be
served from the root of a domain. That is correct for Vercel, Netlify and
Cloudflare Pages. If you deploy to a subpath such as `user.github.io/portfolio/`,
set `base: '/portfolio/'` in `vite.config.js` and change the absolute `/frames/`,
`/fonts/`, `/resume.pdf` and `/og-image.jpg` references in `index.html`,
`src/main.js` and `src/style.css` to match.

---

## Layout

```
index.html               markup, meta/OG + Twitter tags, preload hints, GSAP CDN
vite.config.js           build config
vercel.json              build command + cache headers
package.json

scripts/
  optimize-frames.js     AVIF/WebP/JPG pipeline + de-duplication  (owns FRAMES_VERSION)
  subset-fonts.js        glyph-subsets fonts-src/ -> public/fonts/
  make-og-image.js       generates the 1200x630 social preview
  make-placeholder-resume.js   one-off, generates the stand-in PDF

fonts-src/               COMMITTED source woff2 (Space Grotesk + Inter, variable)

public/
  favicon.svg
  resume.pdf             PLACEHOLDER — overwrite with the real CV
  fonts/                 GENERATED subsets
  og-image.jpg           GENERATED
  frames/v1/             GENERATED. {format}/{width}/frame-001.{ext}
    avif/1280  avif/720
    webp/1280  webp/720
    jpg/1280   jpg/720

src/
  style.css              all styling, hand-written, mobile-first
  main.js                entry point — feature detection and wiring
  generated/frames.json  GENERATED manifest (version + frame count)
  modules/
    env.js               every matchMedia / capability check, in one place
    frameSequence.js     the canvas image sequence + format probes
    scrollAnimations.js  Lenis + GSAP ScrollTrigger
    interactions.js      magnetic buttons, card tilt, marquee
    contactScene.js      the one three.js scene (contact background)
    cursor.js            desktop cursor follower

assect/                  ezgif-frame-001.jpg … ezgif-frame-240.jpg  (SOURCE OF TRUTH, committed)
```

`assect/` is **build-time input only** and is never modified. The runtime fetches
from `public/frames/<version>/` exclusively, and the originals are deliberately not copied
into `dist/` — that would ship 3.6 MB no client ever requests.

`public/frames/v1/` holds all six variants (~13 MB on disk), but **a client
downloads exactly one of them**. Disk size is not payload size, and the folder
is gitignored — Vercel regenerates it from `assect/` on every build.

---

## The frame pipeline

`scripts/optimize-frames.js` reads `assect/ezgif-frame-*.jpg` and writes:

| format | quality | widths |
|---|---|---|
| AVIF | 55 | 1280, 720 |
| WebP | 72 | 1280, 720 |
| JPG  | 78 (mozjpeg, progressive) | 1280, 720 |

Output path: `public/frames/{format}/{width}/frame-001.{ext}`

It is idempotent — existing outputs are skipped unless `--force` is passed — and
prints a before/after size summary when it finishes.

**Monochrome.** Every variant is encoded single-channel. Measured on the source:
mean saturation 0.24/255, max 6/255, i.e. the only colour present is JPEG chroma
noise. Dropping the chroma planes is imperceptible and shrinks every format.

**On AVIF q55 and banding.** Dark gradients are where AVIF usually breaks first,
so frames 1/60/120/180/240 were checked by amplifying `|source − decoded|` 24×
and looking for coherent contour structure in the background. There is none — all
residual error sits on subject edges and high-frequency detail (hair, lapels).
Mean error across dark pixels (luma < 40) is 0.18–0.25 / 255, far below a
perceptible step. **q55 was kept; no increase was needed.**

**Lossless de-duplication (240 → 192).** The source was resampled up from a lower
frame count: every 5th frame is byte-identical to the one before it. Across all
239 consecutive pairs (greyscale, 320px, so the metric tracks subject motion not
JPEG noise) 46 pairs measure a mean absolute difference of exactly 0.000, and two
more sit under 0.35 — 48 frames on a perfect period of 5, source frames 3 to 238.

The pipeline finds these by comparison rather than by hard-coded pattern, so it
generalises to a replacement sequence: each frame is compared against the last
frame *kept* (not the immediately preceding one, which would let every other
frame leak through a long static run) and dropped if the difference is below
`DEDUPE_MAD`. Outputs are then renumbered contiguously 001…N.

Set `DEDUPE = false` in the script to keep every source frame.

**The frame count is generated, not hand-written.** The pipeline emits
`src/generated/frames.json`, which `main.js` imports at build time. Nothing to
keep in sync by hand, and no extra request — it is bundled. A `pruneStale()` pass
also deletes outputs left over from a longer previous run, so shrinking the
sequence can't leave orphaned `frame-193…240` files being served.

---

## Runtime format selection

`frameSequence.js` probes support **once per page** by decoding a 1×1 inline data
URI — first AVIF, then WebP, falling back to JPG. Both probes are data URIs, so
neither costs a request. The result is awaited inside `start()` *before* the fetch
loop begins, which is why this can't be a `<picture>` element: the canvas needs a
single resolved URL per frame, decided in JS.

Width uses the same rule as the frame budget: `< 768px` viewport **or**
`navigator.connection.saveData` → 720w, otherwise 1280w.

`index.html` also emits two `<link rel="preload" as="image" type="image/avif">`
hints, `media`-gated on the same 768px breakpoint. The `type` attribute makes them
self-gating — a browser with no AVIF decoder ignores the hint instead of
downloading something it can't use. Only AVIF is hinted; hinting all three would
make dual-capable browsers fetch the first frame twice.

---

## Cache headers

Frames are immutable build output: a given path always contains the same bytes.
They are served with

```
Cache-Control: public, max-age=31536000, immutable
```

applied to `/frames/<version>/*`, `/fonts/*` and Vite's hashed `/assets/*`.

Things that change **in place**, keeping the same filename — `index.html`,
`/resume.pdf`, `/og-image.jpg` — get `max-age=0, must-revalidate` instead. That
is not "never cache": the browser stores the file and revalidates with an ETag,
so an unchanged file costs a 304 and a changed one is picked up immediately. An
immutable header on those would strand visitors on the old version.

All of this is already configured in [`vercel.json`](vercel.json) — no manual
step on deploy.

### Bumping the frame version

`public/frames/` is versioned: `public/frames/v1/{format}/{width}/frame-NNN.ext`.

**If you re-export the sequence, bump the version.** Frame filenames are not
content-hashed, so `frame-001.avif` would otherwise keep serving last year's
bytes to every returning visitor for a full year.

One line, in [`scripts/optimize-frames.js`](scripts/optimize-frames.js):

```js
export const FRAMES_VERSION = 'v1';   // -> 'v2'
```

Nothing else needs editing. It flows to the runtime through
`src/generated/frames.json` (imported by `src/main.js`) and into `index.html`
through `vite.config.js`, which exposes it as `%VITE_FRAMES_VERSION%` for the
preload hints. The `vercel.json` header rule matches `/frames/:version/:path*`,
so it covers new versions automatically. Delete the old `public/frames/v1/`
folder when you are confident nothing needs it.

---

## Fonts

`fonts-src/` holds the **committed** full woff2 files (Space Grotesk + Inter,
variable, Google's latin and latin-ext splits). They are never modified.

`npm run fonts` subsets them into `public/fonts/`, which is what the site serves.
The character set is read out of `index.html` rather than guessed, plus a fixed
safety set for characters JS produces at runtime (the stat count-up writes
digits) and for punctuation a future content edit might introduce.

```
inter-latin-var.woff2          47.1 KB ->  28.8 KB   -39%
space-grotesk-latin-var.woff2  21.8 KB ->  13.3 KB   -39%
latin-ext (both families)      101.6 KB ->  1.9 KB   -98%
```

The two latin-ext files collapse to near-nothing because nothing on the page
uses a latin-ext codepoint — and because of the `unicode-range` split they are
never requested at all. Served font payload: **69 KB -> 43 KB**.

One known gap: `→` (U+2192) and `↗` (U+2197) are not in Google's latin or
latin-ext subsets, so those arrows render from a system fallback. Subsetting
cannot add a glyph the source file does not contain. If you want them in-brand,
swap `fonts-src/` for the upstream full-coverage woff2 releases.

---

## Social preview image

`npm run og` regenerates `public/og-image.jpg` at 1200x630 from the sequence, so
it never drifts out of date. It scores two candidate frames (the first and the
mid-sequence one) on how dark the region behind the text block is, and uses
whichever wins — currently frame 001, by 4.3 luma.

Text is converted to **SVG outlines** via opentype.js rather than rendered as
`<text>`. That matters because this regenerates in CI: librsvg and Pango both
resolve fonts through fontconfig, which has a different font set on Vercel's
Linux builder than on a Windows dev box, so the same script would silently
produce a different image. Outlines have no such dependency.

---

## Swapping in a new frame sequence

1. Drop the new JPGs into `assect/`, replacing the old ones.
2. If the filename pattern differs, update the matcher in
   [`scripts/optimize-frames.js`](scripts/optimize-frames.js):

```js
.filter((f) => /^ezgif-frame-\d+\.jpe?g$/i.test(f))
```

3. Run `npm run frames:force` (plain `npm run frames` would skip the existing
   outputs).

That's it. The frame count flows through `src/generated/frames.json`
automatically, stale outputs from a longer sequence are pruned, and duplicates
are dropped. **No constant to update by hand.**

The one thing still tuned manually is how much scroll the sequence maps onto,
in `src/style.css`:

```css
.hero { height: 125dvh; }                       /* mobile  */
@media (min-width: 768px) { .hero { height: 175dvh; } }   /* desktop */
```

The output path scheme lives in one place, `frameUrl` in `src/main.js`:

```js
const frameUrl = (i, format) =>
  `/frames/${format}/${FRAME_WIDTH}/frame-${String(i + 1).padStart(3, '0')}.${format}`;
```

Nothing else is frame-count aware — the sequence maps scroll progress 0→1 onto
whatever number of frames it ends up holding.

---

## Swapping in the real resume

Overwrite `public/resume.pdf`. Nothing else changes; the download filename is set
by the `download` attribute on the button in `index.html`.

---

## How the hero sequence works

**One canvas, no `<img>` swapping.** Every frame is decoded once into an
`Image` and then blitted with `drawImage`. Changing an `<img>` `src` per frame
would force a decode on the main thread on every scroll tick.

**Fractional frame index + cross-fade.** Scroll progress maps to a *float*
position in the frame list. The integer part picks frame A, the fraction becomes
the alpha of frame B drawn on top. Over an opaque base that composites to
`(1-t)·A + t·B` — a real blend, not a snap. This is what makes the reduced mobile
frame budget invisible.

**Frame-rate-independent lerp.** The drawn position chases the scroll position
each frame. A plain `current += (target - current) * k` travels twice as far per
second at 120Hz as at 60Hz, so the constant is re-derived from the actual frame
delta:

```
k' = 1 - (1 - k) ^ (dt / 16.67ms)
```

**DPR capped at 2.** `canvas.width = cssWidth * min(devicePixelRatio, 2)`. A 3x
phone would otherwise allocate 2.25× the pixels of a 2x one for a difference
nobody can see.

**Cover scaling.** Scale by `max(canvasW/imgW, canvasH/imgH)` and centre the
overflow — the portrait fills any aspect ratio without ever being stretched.

**Debounced resize.** 150ms, and the canvas is only re-sized when the pixel
dimensions actually changed.

---

## Performance behaviour

| Condition | What happens |
|---|---|
| Viewport >= 768px, no Data Saver | Every 2nd frame — 96 images — at 1280w |
| Viewport < 768px **or** `navigator.connection.saveData` | Every 4th frame — 48 images — at 720w |
| AVIF supported | `/frames/v1/avif/…` |
| WebP but not AVIF | `/frames/v1/webp/…` |
| Neither | `/frames/v1/jpg/…` |
| `prefers-reduced-motion: reduce` | One static frame. No scroll sequence, no Lenis, no GSAP animations, no scroll indicator, no marquee, no tilt, no three.js |
| Contact section off-screen | three.js render loop paused via `IntersectionObserver` |
| Marquee off-screen / hovered / tab hidden | Tween paused |
| Hero off-screen | Canvas `requestAnimationFrame` loop stopped |
| Touch device | Cursor follower, magnetic buttons and tilt never initialise; cards get a press-in scale instead |

Measured transfer, production build, cold cache, full scroll walk:

| | mobile (375px) | desktop (1440px) |
|---|---|---|
| frames | 392 KB (48) | 1159 KB (96) |
| fonts | 43 KB | 43 KB |
| GSAP (CDN) | 47 KB | 47 KB |
| app JS/CSS/HTML | 25 KB | 138 KB |
| **total** | **507 KB** | **1387 KB (1.35 MB)** |

Lighthouse, mobile emulation, simulated Slow 4G (1638 kbps / 150ms RTT / 4x CPU),
median of 5 runs: **Performance 100, Accessibility 100, Best Practices 100,
SEO 100**. LCP 1.9s, CLS 0, TBT 52ms, Speed Index 1.4s, FCP 0.9s.

three.js is a dynamic `import()`, so phones never download it at all.

---

## Accessibility

- Semantic landmarks (`header` / `main` / `section` / `footer`), single `h1`,
  no skipped heading levels.
- Skip-to-content link, visible `:focus-visible` rings, keyboard-navigable
  anchors that move focus to the target section.
- The hero canvas carries `role="img"` and an `aria-label` describing the portrait.
- The loading line is a labelled `role="progressbar"`.
- All hover affordances have focus equivalents; no functionality is hover-only.

---

## Stack

Vanilla HTML/CSS/JS · Vite · GSAP + ScrollTrigger (CDN) · Lenis · three.js
(contact background only). No frameworks, no CSS libraries.

---

## Deploying to Vercel

Everything is configured in [`vercel.json`](vercel.json): build command, output
directory and cache headers. `base: '/'` in `vite.config.js` is correct for a
root deploy, which is what Vercel gives you.

**First time, from the project root:**

```bash
npm i -g vercel        # once, if you don't have the CLI
vercel login
vercel link            # connect this folder to a Vercel project
vercel --prod          # build and deploy to production
```

**Or connect the GitHub repo instead** (recommended — every push to `main`
deploys automatically):

1. vercel.com → **Add New… → Project** → import
   `kottanaindrakiran/MyPortfolio`
2. Framework preset: **Other**. Leave Build Command and Output Directory blank —
   `vercel.json` supplies `npm run build` and `dist`.
3. Deploy.

**Subsequent deploys:**

```bash
git push origin main   # if the GitHub integration is connected
vercel --prod          # or, to deploy the local working tree directly
```

### What the build does on Vercel

`npm run build` runs `npm run assets` first, which regenerates the frames, the
font subsets and the OG image from the committed sources. Expect **4–7 minutes**
for a cold build — 1152 sharp encodes is the bulk of it. Vercel's build cache
persists `node_modules` but not `public/frames/`, so this cost is per-build.

If that ever becomes annoying, the escape hatch is to commit `public/frames/`
(~13 MB) and drop `frames` from the `assets` script. It is a deliberate trade:
repo size against build time.

### sharp on Vercel

**Checked, and it should just work.** sharp ships prebuilt platform binaries as
optional dependencies, and `package-lock.json` here contains all of them —
including `@img/sharp-linux-x64` and `@img/sharp-libvips-linux-x64` — so
Vercel's Linux x64 builder installs the right one.

The known failure mode is a lockfile generated on one OS that omits other
platforms' optional deps (an npm bug that has bitten a lot of people). If a
build ever fails with `Could not load the "sharp" module using the linux-x64
runtime`, the fix is one of:

```bash
# regenerate the lockfile with every platform included
npm install --os=linux --cpu=x64 sharp
# or, as a Vercel install-command override
npm install --include=optional
```

`opentype.js` and `subset-font` are pure JS/WASM, so they carry no platform risk.
