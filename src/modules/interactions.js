/**
 * interactions.js
 *
 * Pointer-driven and continuously-running effects: magnetic buttons, card
 * depth, and the marquee strip.
 *
 * Rules that apply to everything in here:
 *  - transform and opacity only, so nothing touches layout
 *  - fine-pointer effects gate on `(pointer: fine)`, never on viewport width —
 *    a narrow desktop window still has a mouse, a wide tablet still does not
 *  - anything that runs continuously is paused by IntersectionObserver
 *  - none of it is required to use the page; every target works without it
 */

const gsap = window.gsap;

/** True mouse/trackpad. Touch and stylus both fail this, which is the point. */
const finePointer = () => window.matchMedia('(pointer: fine)').matches;

/* ------------------------------------------------------------- magnetic */

const MAGNET_STRENGTH = 0.32;
const MAGNET_SCALE = 1.03;

/**
 * Buttons and contact links drift toward the cursor while it is over them.
 * quickTo keeps this to a single cached tween per axis rather than allocating
 * a new tween on every pointermove.
 */
function initMagnetic() {
  if (!finePointer()) return;

  document.querySelectorAll('[data-magnetic]').forEach((el) => {
    const xTo = gsap.quickTo(el, 'x', { duration: 0.45, ease: 'power3.out' });
    const yTo = gsap.quickTo(el, 'y', { duration: 0.45, ease: 'power3.out' });
    const sTo = gsap.quickTo(el, 'scale', { duration: 0.35, ease: 'power3.out' });

    const onMove = (e) => {
      const r = el.getBoundingClientRect();
      xTo((e.clientX - (r.left + r.width / 2)) * MAGNET_STRENGTH);
      yTo((e.clientY - (r.top + r.height / 2)) * MAGNET_STRENGTH);
    };
    const onEnter = () => sTo(MAGNET_SCALE);
    const onLeave = () => {
      xTo(0);
      yTo(0);
      sTo(1);
    };

    el.addEventListener('pointerenter', onEnter);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerleave', onLeave);
    // Keyboard users get the same affordance without a pointer.
    el.addEventListener('focus', onEnter);
    el.addEventListener('blur', onLeave);
  });
}

/* ----------------------------------------------------------- card depth */

const TILT_MAX_DEG = 5;

/**
 * Desktop: a small 3D tilt tracking the cursor. Touch: a press-in scale plus a
 * shadow lift, which is the equivalent affordance for a device with no hover.
 *
 * The IntersectionObserver is what keeps this honest — off-screen cards do no
 * work at all, even if a stray pointer event reaches them.
 */
function initCardDepth() {
  const cards = document.querySelectorAll('[data-tilt]');
  if (!cards.length) return;

  const visible = new WeakSet();
  const io = new IntersectionObserver(
    (entries) => {
      entries.forEach((e) => (e.isIntersecting ? visible.add(e.target) : visible.delete(e.target)));
    },
    { rootMargin: '10% 0px' }
  );

  const fine = finePointer();

  cards.forEach((card) => {
    io.observe(card);

    if (fine) {
      const rxTo = gsap.quickTo(card, 'rotationX', { duration: 0.5, ease: 'power3.out' });
      const ryTo = gsap.quickTo(card, 'rotationY', { duration: 0.5, ease: 'power3.out' });
      const szTo = gsap.quickTo(card, 'scale', { duration: 0.5, ease: 'power3.out' });

      card.addEventListener('pointermove', (e) => {
        if (!visible.has(card)) return;
        const r = card.getBoundingClientRect();
        const nx = (e.clientX - (r.left + r.width / 2)) / (r.width / 2);
        const ny = (e.clientY - (r.top + r.height / 2)) / (r.height / 2);
        ryTo(gsap.utils.clamp(-1, 1, nx) * TILT_MAX_DEG);
        rxTo(gsap.utils.clamp(-1, 1, ny) * -TILT_MAX_DEG);
        szTo(1.012);
      });
      card.addEventListener('pointerleave', () => {
        rxTo(0);
        ryTo(0);
        szTo(1);
      });
    } else {
      // Touch equivalent: press-in, then release.
      const press = () => {
        card.dataset.pressed = 'true';
        gsap.to(card, { scale: 0.985, duration: 0.18, ease: 'power2.out', overwrite: true });
      };
      const release = () => {
        delete card.dataset.pressed;
        gsap.to(card, { scale: 1, duration: 0.35, ease: 'power2.out', overwrite: true });
      };
      card.addEventListener('pointerdown', press, { passive: true });
      card.addEventListener('pointerup', release, { passive: true });
      card.addEventListener('pointercancel', release, { passive: true });
      card.addEventListener('pointerleave', release, { passive: true });
    }
  });
}

/* ------------------------------------------------------------- marquee */

const MARQUEE_SECONDS = 42;

/**
 * The track holds the same group twice, so translating it by exactly -50%
 * lands on a pixel-identical frame and the repeat is invisible. One tween on
 * one element — the individual words are never touched.
 */
function initMarquee() {
  const strip = document.querySelector('[data-marquee]');
  const track = document.querySelector('[data-marquee-track]');
  if (!strip || !track) return;

  const tween = gsap.to(track, {
    xPercent: -50,
    duration: MARQUEE_SECONDS,
    ease: 'none',
    repeat: -1,
  });

  let onScreen = false;
  let held = false;
  const sync = () => (onScreen && !held ? tween.play() : tween.pause());

  const io = new IntersectionObserver(
    (entries) => {
      onScreen = entries[0].isIntersecting;
      sync();
    },
    { threshold: 0 }
  );
  io.observe(strip);

  // Pause on hover (desktop) and on touch-and-hold (mobile).
  const hold = () => { held = true; sync(); };
  const free = () => { held = false; sync(); };
  strip.addEventListener('pointerenter', hold);
  strip.addEventListener('pointerleave', free);
  strip.addEventListener('pointerdown', hold, { passive: true });
  strip.addEventListener('pointerup', free, { passive: true });
  strip.addEventListener('pointercancel', free, { passive: true });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) tween.pause();
    else sync();
  });
}

/* -------------------------------------------------------------- public */

export function initInteractions() {
  if (!gsap) return;
  initMagnetic();
  initCardDepth();
  initMarquee();
}
