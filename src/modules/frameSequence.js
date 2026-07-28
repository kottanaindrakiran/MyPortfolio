/**
 * frameSequence.js
 *
 * Scroll-driven image sequence rendered to a single <canvas>.
 *
 * Design notes, since a few things here are non-obvious:
 *
 *  - One canvas, one 2D context. We never swap an <img> src: that would force a
 *    fresh decode on the main thread every frame. Instead every frame is decoded
 *    once up front and then blitted with drawImage.
 *
 *  - Scroll maps to a *fractional* frame position, not an integer. The fraction
 *    is used as a cross-fade alpha between two adjacent frames, so the sequence
 *    genuinely interpolates instead of snapping. This is what keeps it smooth
 *    when we are only holding every 4th frame on mobile.
 *
 *  - The lerp is frame-rate independent (see `smoothTowards`), so a 120Hz iPad
 *    and a 60Hz laptop settle at the same speed.
 */

/** How fast the drawn position chases the scroll position. Higher = snappier. */
const LERP_PER_FRAME = 0.15;
/** The reference frame duration the lerp constant was tuned against (60fps). */
const REFERENCE_FRAME_MS = 1000 / 60;

/** Frames that must be decoded before we let the hero start. */
const PRIORITY_FRAMES = 20;
/** Parallel requests. Enough to saturate 4G without head-of-line blocking. */
const PRIORITY_CONCURRENCY = 6;
const BACKGROUND_CONCURRENCY = 3;

const RESIZE_DEBOUNCE_MS = 150;

const clamp = (v, min, max) => (v < min ? min : v > max ? max : v);

/* ------------------------------------------------------ format detection */

/**
 * 1x1 payloads, generated with sharp. Decoding one of these is the only
 * reliable support test — `canPlayType`-style APIs don't exist for images, and
 * a CSS `image-set` check doesn't tell you whether the decoder is actually
 * present. Both are inline data URIs, so neither costs a request.
 */
const AVIF_PROBE =
  'data:image/avif;base64,AAAAHGZ0eXBhdmlmAAAAAG1pZjFhdmlmbWlhZgAAANRtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAACJpbG9jAAAAAERAAAEAAQAAAAAA+AABAAAAAAAAAB8AAAAjaWluZgAAAAAAAQAAABVpbmZlAgAAAAABAABhdjAxAAAAAA5waXRtAAAAAAABAAAAVGlwcnAAAAA2aXBjbwAAAAxhdjFDgSACAAAAABRpc3BlAAAAAAAAAAEAAAABAAAADnBpeGkAAAAAAQgAAAAWaXBtYQAAAAAAAAABAAEDgQIDAAAAJ21kYXQSAAoHOAAGkBDQaTISHYJixO4444FlYACQNiCb1+tk';
const WEBP_PROBE =
  'data:image/webp;base64,UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEABUB8JaQAA3AA/vDmwAA=';

function canDecode(dataUri) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img.width === 1 && img.height === 1);
    img.onerror = () => resolve(false);
    img.src = dataUri;
  });
}

let formatPromise = null;

/**
 * Resolves to 'avif' | 'webp' | 'jpg'. Runs the probes at most once per page,
 * regardless of how many callers ask. AVIF is tried first because it is by far
 * the smallest here; JPG is the floor and always exists.
 */
export function detectFormat() {
  if (!formatPromise) {
    formatPromise = (async () => {
      if (await canDecode(AVIF_PROBE)) return 'avif';
      if (await canDecode(WEBP_PROBE)) return 'webp';
      return 'jpg';
    })();
  }
  return formatPromise;
}

/**
 * Frame-rate independent lerp.
 *
 * A naive `current += (target - current) * k` moves 2x further per second at
 * 120fps than at 60fps. Re-deriving k for the actual elapsed time keeps the
 * easing curve identical regardless of refresh rate:
 *
 *   k' = 1 - (1 - k) ^ (dt / referenceFrame)
 */
function smoothTowards(current, target, k, dtMs) {
  const exponent = clamp(dtMs / REFERENCE_FRAME_MS, 0, 4);
  const factor = 1 - Math.pow(1 - k, exponent);
  return current + (target - current) * factor;
}

export function createFrameSequence({
  canvas,
  totalFrames = 240,
  /**
   * Frame stride. 1 = every frame (desktop). 4 = every 4th frame, i.e. 60
   * images instead of 240 on mobile / Data Saver.
   */
  step = 1,
  /**
   * (index, format) -> URL. `index` is 0-based into the ORIGINAL sequence;
   * `format` is whatever detectFormat() settled on ('avif' | 'webp' | 'jpg').
   */
  src,
  /** Render exactly one frame and never animate. Used for prefers-reduced-motion. */
  staticOnly = false,
  /** Which original-sequence frame to show in static mode. */
  staticFrame = 0,
  onProgress = () => {},
} = {}) {
  const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });

  /**
   * The original-sequence frame numbers we will actually fetch.
   * With step = 4 this is [0, 4, 8, ... 236] -> exactly 60 entries.
   * Everything downstream indexes into THIS list, not into 0..239, so the
   * frame-skipping logic exists in one place only.
   */
  const sources = [];
  if (staticOnly) {
    sources.push(clamp(staticFrame, 0, totalFrames - 1));
  } else {
    for (let i = 0; i < totalFrames; i += step) sources.push(i);
  }

  const lastIndex = sources.length - 1;

  const images = new Array(sources.length).fill(null);
  const IDLE = 0;
  const PENDING = 1;
  const READY = 2;
  const FAILED = 3;
  const state = new Array(sources.length).fill(IDLE);

  let targetPos = 0;
  let currentPos = 0;
  let needsRender = true;
  let running = false;
  let active = true;
  let rafId = 0;
  let lastTime = 0;
  let destroyed = false;
  let resizeTimer = 0;
  /** Settled by detectFormat() before the fetch loop starts. */
  let format = 'jpg';

  /* ---------------------------------------------------------------- loading */

  /**
   * @param {number}  i       index into `sources`
   * @param {boolean} eager   force an immediate decode
   *
   * `eager` is only used for the priority batch. Calling decode() on all 240
   * frames pins every one of them as an uncompressed bitmap — at 1280x720 that
   * is ~3.5MB each, i.e. most of a gigabyte — and the browser starts refusing
   * requests with ERR_INSUFFICIENT_RESOURCES. Background frames are fetched and
   * left for the browser to decode on first draw, which keeps them as ~16KB of
   * compressed JPEG until they are actually needed.
   */
  function loadOne(i, eager = false) {
    if (state[i] !== IDLE) return Promise.resolve();
    state[i] = PENDING;

    return new Promise((resolve) => {
      const img = new Image();
      img.decoding = 'async';

      const succeed = () => {
        if (destroyed) return resolve();
        images[i] = img;
        state[i] = READY;
        needsRender = true;
        // A newly arrived frame may be the one we are currently showing.
        if (!running) draw();
        resolve();
      };
      const fail = () => {
        state[i] = FAILED;
        resolve();
      };

      img.onerror = fail;
      img.onload = () => {
        // decode() moves the JPEG decode off the main thread. It can reject in
        // a few edge cases (older Safari, detached images); either way the
        // image is usable, so both paths resolve the same.
        if (eager && typeof img.decode === 'function') img.decode().then(succeed, succeed);
        else succeed();
      };
      img.src = src(sources[i], format);
    });
  }

  /** Simple bounded-concurrency queue; keeps the network from thrashing. */
  async function runQueue(list, concurrency, { eager = false, onEach } = {}) {
    let cursor = 0;
    const workerCount = Math.min(concurrency, list.length);
    const workers = [];
    for (let w = 0; w < workerCount; w += 1) {
      workers.push(
        (async () => {
          while (cursor < list.length && !destroyed) {
            const i = list[cursor];
            cursor += 1;
            await loadOne(i, eager);
            if (onEach) onEach();
          }
        })()
      );
    }
    await Promise.all(workers);
  }

  /**
   * Progressive preload: a small priority batch first so the hero can start,
   * then the remainder in the background at lower concurrency, then one retry
   * pass for anything the network dropped (flaky mobile connections do this).
   */
  async function preload() {
    const priorityCount = Math.min(PRIORITY_FRAMES, sources.length);
    const priority = [];
    for (let i = 0; i < priorityCount; i += 1) priority.push(i);

    let done = 0;
    await runQueue(priority, PRIORITY_CONCURRENCY, {
      eager: true,
      onEach: () => {
        done += 1;
        onProgress(done / priorityCount);
      },
    });

    if (destroyed) return;

    const rest = [];
    for (let i = priorityCount; i < sources.length; i += 1) rest.push(i);

    // Deliberately not awaited: the hero is already interactive.
    runQueue(rest, BACKGROUND_CONCURRENCY).then(() => {
      if (destroyed) return;
      const failed = [];
      for (let i = 0; i < state.length; i += 1) {
        if (state[i] === FAILED) {
          state[i] = IDLE; // allow one more attempt
          failed.push(i);
        }
      }
      if (failed.length) runQueue(failed, 2);
    });
  }

  /* --------------------------------------------------------------- drawing */

  function sizeCanvas() {
    // Cap DPR at 2. A 3x phone would otherwise allocate 2.25x the pixels for a
    // difference nobody can see, and blow the memory budget on a big canvas.
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssWidth = canvas.clientWidth || window.innerWidth;
    const cssHeight = canvas.clientHeight || window.innerHeight;

    const w = Math.max(1, Math.round(cssWidth * dpr));
    const h = Math.max(1, Math.round(cssHeight * dpr));

    if (canvas.width === w && canvas.height === h) return false;

    canvas.width = w;
    canvas.height = h;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    return true;
  }

  /**
   * "cover" fit: scale by the LARGER of the two ratios so the image always
   * overflows the shorter axis rather than letterboxing, then centre the
   * overflow. Aspect ratio is never touched, so the portrait can't stretch.
   */
  function drawCover(img, alpha) {
    const cw = canvas.width;
    const ch = canvas.height;
    const iw = img.naturalWidth;
    const ih = img.naturalHeight;
    if (!iw || !ih) return;

    const scale = Math.max(cw / iw, ch / ih);
    const dw = iw * scale;
    const dh = ih * scale;

    ctx.globalAlpha = alpha;
    ctx.drawImage(img, (cw - dw) / 2, (ch - dh) / 2, dw, dh);
    ctx.globalAlpha = 1;
  }

  /**
   * Frames arrive out of order early on. Rather than flash black, walk outward
   * from the wanted index and use the closest frame that is actually decoded.
   */
  function nearestReady(i) {
    if (state[i] === READY) return images[i];
    for (let d = 1; d <= sources.length; d += 1) {
      const lo = i - d;
      const hi = i + d;
      if (lo >= 0 && state[lo] === READY) return images[lo];
      if (hi <= lastIndex && state[hi] === READY) return images[hi];
    }
    return null;
  }

  function draw() {
    if (!canvas.width || !canvas.height) return;

    const pos = clamp(currentPos, 0, lastIndex);
    const a = Math.floor(pos);
    const b = Math.min(a + 1, lastIndex);
    const t = pos - a; // fractional position between frame a and frame b

    const imgA = nearestReady(a);
    const imgB = a === b ? imgA : nearestReady(b);

    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    if (!imgA && !imgB) return;
    if (!imgA) {
      drawCover(imgB, 1);
      return;
    }

    drawCover(imgA, 1);
    // Cross-fade the next frame in at the fractional alpha. Over an opaque
    // base this composites to (1-t)*A + t*B, i.e. a true blend between frames.
    // This is what hides the 4-frame gaps in the mobile budget.
    if (imgB && imgB !== imgA && t > 0.004) drawCover(imgB, t);
  }

  /* ------------------------------------------------------------------ loop */

  function tick(now) {
    if (destroyed) return;
    rafId = requestAnimationFrame(tick);

    const dt = lastTime ? now - lastTime : REFERENCE_FRAME_MS;
    lastTime = now;

    const delta = targetPos - currentPos;
    if (Math.abs(delta) < 0.0008) {
      currentPos = targetPos;
      if (!needsRender) return; // settled and nothing new decoded: skip the draw
    } else {
      currentPos = smoothTowards(currentPos, targetPos, LERP_PER_FRAME, dt);
    }

    needsRender = false;
    draw();
  }

  function startLoop() {
    if (running || staticOnly || destroyed) return;
    running = true;
    lastTime = 0;
    rafId = requestAnimationFrame(tick);
  }

  function stopLoop() {
    if (!running) return;
    running = false;
    cancelAnimationFrame(rafId);
  }

  /* --------------------------------------------------------------- resizing */

  function handleResize() {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      if (sizeCanvas()) {
        needsRender = true;
        draw();
      }
    }, RESIZE_DEBOUNCE_MS);
  }

  /* ----------------------------------------------------------------- public */

  return {
    /** Number of images actually held in memory. */
    get frameCount() {
      return sources.length;
    },

    /** Which encoding the probes settled on. Only meaningful after start(). */
    get format() {
      return format;
    },

    /** Kick off preloading. Resolves once the priority batch is decoded. */
    async start() {
      sizeCanvas();
      window.addEventListener('resize', handleResize, { passive: true });
      window.addEventListener('orientationchange', handleResize, { passive: true });

      // Must settle before the fetch loop: every URL depends on it. The probes
      // are inline data URIs, so this is a decode, not a round trip.
      format = await detectFormat();
      if (destroyed) return;

      await preload();
      if (destroyed) return;

      draw();
      if (!staticOnly && active) startLoop();
    },

    /** 0..1 scroll progress through the hero. */
    setProgress(p) {
      targetPos = clamp(p, 0, 1) * lastIndex;
      // If the loop is stopped there is nothing to advance the lerp, so honour
      // the new position immediately. This makes the endpoint handling
      // independent of whether ScrollTrigger fires onLeave before or after
      // onToggle.
      if (!running && !staticOnly) {
        currentPos = targetPos;
        needsRender = true;
        draw();
      }
    },

    /**
     * Pause the render loop when the hero is off-screen.
     *
     * Deactivating has to settle first. ScrollTrigger flips isActive off the
     * instant the scroll passes the hero's end, which can happen while the lerp
     * is still catching up — a fast flick or an anchor jump to the next section
     * would otherwise stop the loop mid-interpolation and freeze the canvas on
     * whatever mid-sequence frame it had reached. Snapping to the target and
     * drawing once guarantees the boundary frame is the one left on screen.
     *
     * This does not alter the lerp itself: while the loop runs, every step
     * still goes through smoothTowards() untouched.
     */
    setActive(next) {
      if (staticOnly || next === active) return;
      active = next;
      if (active) {
        startLoop();
        return;
      }
      stopLoop();
      currentPos = targetPos;
      needsRender = true;
      draw();
    },

    destroy() {
      destroyed = true;
      stopLoop();
      window.clearTimeout(resizeTimer);
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('orientationchange', handleResize);
    },
  };
}
