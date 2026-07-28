/**
 * scrollAnimations.js
 *
 * Lenis for the scroll feel, GSAP ScrollTrigger for everything triggered by it.
 * Every animation in here is additive: the page is fully readable and usable if
 * this module never runs (see the `html.anim` gate in style.css).
 */

import Lenis from 'lenis';

const gsap = window.gsap;
const ScrollTrigger = window.ScrollTrigger;

let lenis = null;

/**
 * Wire Lenis into GSAP's ticker. Lenis owns the scroll position, so GSAP has to
 * be told when it changes, and Lenis has to be stepped from a single rAF rather
 * than running its own alongside GSAP's.
 */
function initLenis() {
  lenis = new Lenis({
    duration: 1.05,
    easing: (t) => Math.min(1, 1.001 - Math.pow(2, -10 * t)),
    smoothWheel: true,
    // Native touch scrolling on mobile: momentum there is already good and
    // hijacking it costs frames on exactly the devices that can't spare them.
    syncTouch: false,
  });

  lenis.on('scroll', ScrollTrigger.update);
  gsap.ticker.add((time) => lenis.raf(time * 1000));
  gsap.ticker.lagSmoothing(0);

  return lenis;
}

/** Anchor links have to go through Lenis, or they fight it and snap. */
function initAnchors() {
  document.querySelectorAll('a[href^="#"]').forEach((link) => {
    link.addEventListener('click', (event) => {
      const id = link.getAttribute('href');
      if (!id || id === '#') return;
      const target = document.querySelector(id);
      if (!target) return;
      event.preventDefault();
      if (lenis) lenis.scrollTo(target, { offset: 0 });
      else target.scrollIntoView();
      // Keyboard users must land on the section, not stay on the nav link.
      target.setAttribute('tabindex', '-1');
      target.focus({ preventScroll: true });
    });
  });
}

/* -------------------------------------------------------------------- hero */

function initHero(sequence) {
  const hero = document.getElementById('hero');
  if (!hero) return;

  // Drives the canvas. `scrub` is intentionally NOT used here: the sequence
  // does its own lerp internally, and layering GSAP's scrub on top would smooth
  // the value twice and feel laggy.
  ScrollTrigger.create({
    trigger: hero,
    start: 'top top',
    end: 'bottom bottom',
    onUpdate: (self) => sequence.setProgress(self.progress),
    onToggle: (self) => sequence.setActive(self.isActive),
    // Pin the endpoints explicitly. onUpdate is not guaranteed to land on
    // exactly 0 or 1 before the trigger toggles inactive, and the sequence
    // settles to whatever the last reported progress was.
    onLeave: () => sequence.setProgress(1),
    onLeaveBack: () => sequence.setProgress(0),
  });

  /**
   * Both fades below are expressed as a fraction of the hero's actual SCROLL
   * RANGE (height minus the sticky viewport), not as a percentage of its
   * height. With a 1.75vh hero the two are wildly different — `38% top` would
   * land at 89% of the available scroll, leaving the title as a barely-visible
   * grey ghost for most of the section. As a function it also survives a
   * viewport resize, since ScrollTrigger re-evaluates on refresh.
   */
  const range = () => Math.max(1, hero.offsetHeight - window.innerHeight);

  /**
   * Hold, then fade. The tween does not begin until 35% of the hero's scroll
   * range has passed, so the name and title are fully opaque for the whole
   * first third — long enough to actually be read — and are clear by 65%, well
   * before the hero unpins. Both bounds are fractions of the scroll range, so
   * the proportions are identical on mobile (1.25vh) and desktop (1.75vh).
   *
   * `ease: 'none'` keeps opacity linear against scroll, which is both the most
   * predictable to the eye and directly verifiable (50% of the range => 0.5).
   */
  const HOLD_UNTIL = 0.35;
  const GONE_BY = 0.65;

  const overlay = document.getElementById('hero-overlay');
  if (overlay) {
    gsap.fromTo(
      overlay,
      { opacity: 1, y: 0 },
      {
        opacity: 0,
        y: -40,
        ease: 'none',
        scrollTrigger: {
          trigger: hero,
          start: () => `top+=${range() * HOLD_UNTIL} top`,
          end: () => `top+=${range() * GONE_BY} top`,
          scrub: true,
        },
      }
    );
  }

  const cue = document.getElementById('hero-cue');
  if (cue) {
    gsap.to(cue, {
      opacity: 0,
      ease: 'none',
      scrollTrigger: {
        trigger: hero,
        start: 'top top',
        end: () => `+=${range() * 0.16}`,
        scrub: true,
      },
    });
  }

  initHeroRoles(hero, HOLD_UNTIL);
}

/* -------------------------------------------------------------- hero roles */

/**
 * Scroll-driven role cycle. The roles divide the opaque window (0 -> HOLD_UNTIL
 * of the hero's scroll range) into equal slices, so the last role is showing by
 * the time the block starts fading and nothing swaps mid-fade.
 *
 * The swap is a discrete 150ms slide+fade rather than a scrubbed tween: scrubbing
 * would leave two roles cross-dissolved and unreadable for most of each slice.
 * Direction follows scroll direction, so scrolling back up reverses cleanly.
 */
const ROLE_DWELL_MS = 400;

function initHeroRoles(hero, holdUntil) {
  const items = gsap.utils.toArray('[data-role]');
  if (items.length < 2) return;

  const slice = holdUntil / items.length;

  let current = 0; // what is on screen
  let desired = 0; // what the scroll position asks for
  let lastSwapAt = performance.now();
  let timer = 0;

  gsap.set(items, { yPercent: 110, opacity: 0 });
  gsap.set(items[0], { yPercent: 0, opacity: 1 });

  function swap(next) {
    const dir = next > current ? 1 : -1;

    gsap.to(items[current], {
      yPercent: -110 * dir,
      opacity: 0,
      duration: 0.15,
      ease: 'power2.in',
      overwrite: true,
    });
    gsap.fromTo(
      items[next],
      { yPercent: 110 * dir, opacity: 0 },
      { yPercent: 0, opacity: 1, duration: 0.15, ease: 'power2.out', overwrite: true }
    );

    current = next;
    lastSwapAt = performance.now();
  }

  /**
   * Minimum-dwell gate.
   *
   * Scroll still owns the order and the direction — `desired` comes straight
   * from scroll progress — but a swap cannot fire until the role on screen has
   * been visible for ROLE_DWELL_MS. Advancing one step at a time means a fast
   * flick plays the roles through in sequence (finishing shortly after the
   * opaque window) instead of skipping four of them in a single frame.
   */
  function pump() {
    window.clearTimeout(timer);
    if (current === desired) return;

    const waited = performance.now() - lastSwapAt;
    if (waited >= ROLE_DWELL_MS) {
      swap(current + Math.sign(desired - current));
    }
    if (current !== desired) {
      const remaining = Math.max(0, ROLE_DWELL_MS - (performance.now() - lastSwapAt));
      timer = window.setTimeout(pump, remaining + 16);
    }
  }

  ScrollTrigger.create({
    trigger: hero,
    start: 'top top',
    end: 'bottom bottom',
    onUpdate: (self) => {
      // Past the opaque window the index pins to the last role; the block is
      // fading out by then, so there is nothing further to swap to.
      desired = Math.min(items.length - 1, Math.floor(self.progress / slice));
      pump();
    },
  });
}

/* --------------------------------------------------------- split headings */

/**
 * Per-character 3D reveal on section headings.
 *
 * Characters nest inside words: `.word > .char`. The word wrapper is what keeps
 * line breaking intact — a flat list of character spans would let the browser
 * break mid-word. `<br>` is preserved so the About heading keeps its two lines.
 *
 * Each character flips down from rotateX(-90deg) about its top edge. The
 * perspective lives on the heading, so all characters share one vanishing point
 * rather than each getting its own (which reads as noise, not depth).
 *
 * Accessibility: the heading gets an aria-label carrying the original string and
 * the generated spans are aria-hidden, so assistive tech reads one sentence
 * rather than spelling it out character by character.
 *
 * Applied to section headings only — never the hero name, body copy, project
 * titles or skill items.
 */
const CHAR_STAGGER = 0.025;
const CHAR_DURATION = 0.6;

function initSplitHeadings() {
  gsap.utils.toArray('[data-split]').forEach((heading) => {
    /* Built from the child nodes rather than textContent, because textContent
       joins across a <br> with no separator — "hold up" + "under real traffic"
       became "hold upunder real traffic" in the accessible name. */
    const words = [];
    const pieces = [];

    heading.childNodes.forEach((node) => {
      if (node.nodeType === Node.ELEMENT_NODE && node.tagName === 'BR') {
        pieces.push('<br>');
        return;
      }
      const text = node.textContent;
      if (!text || !text.trim()) return;

      text.trim().split(/\s+/).forEach((word) => {
        words.push(word);
        const chars = [...word]
          .map((ch) => {
            // Escape, and keep an nbsp from collapsing the way a space would.
            const safe = ch
              .replace(/&/g, '&amp;')
              .replace(/</g, '&lt;')
              .replace(/>/g, '&gt;');
            return `<span class="char">${safe}</span>`;
          })
          .join('');
        pieces.push(`<span class="word">${chars}</span>`);
      });
    });

    // Keep the readable string before the DOM is replaced.
    heading.setAttribute('aria-label', words.join(' '));
    heading.innerHTML = pieces.join(' ');
    heading.querySelectorAll('.word').forEach((w) => w.setAttribute('aria-hidden', 'true'));

    const chars = heading.querySelectorAll('.char');
    if (!chars.length) return;

    gsap.set(chars, { rotateX: -90, yPercent: 42, opacity: 0 });
    gsap.to(chars, {
      rotateX: 0,
      yPercent: 0,
      opacity: 1,
      duration: CHAR_DURATION,
      ease: 'back.out(1.7)',
      stagger: CHAR_STAGGER,
      scrollTrigger: { trigger: heading, start: 'top 88%', once: true },
    });
  });
}

/* -------------------------------------------------------- section numbers */

function initSectionNumbers() {
  gsap.utils.toArray('[data-section-num]').forEach((el) => {
    gsap.set(el, { scale: 0.86, transformOrigin: '0% 50%' });
    gsap.to(el, {
      opacity: 1,
      scale: 1,
      duration: 0.7,
      ease: 'back.out(2)',
      scrollTrigger: { trigger: el, start: 'top 92%', once: true },
    });
  });
}

/* ------------------------------------------------------------- nav active */

/**
 * Highlights the nav item for whichever section currently owns the viewport.
 * One trigger per section, toggling a data attribute — no class thrash, no
 * layout reads during scroll.
 */
function initNavActive() {
  const links = gsap.utils.toArray('.topbar__nav a');
  if (!links.length) return;

  /**
   * A Set rather than a single value, because leaving a section and entering
   * the next are two separate toggles and their order is not guaranteed. It
   * also means scrolling back up into the hero — which no nav item points at —
   * correctly clears the highlight instead of stranding it on Contact.
   */
  const active = new Set();

  const paint = () => {
    links.forEach((a) => {
      const id = a.getAttribute('href').slice(1);
      if (active.has(id)) a.dataset.active = 'true';
      else delete a.dataset.active;
    });
  };

  links.forEach((link) => {
    const id = link.getAttribute('href').slice(1);
    const section = document.getElementById(id);
    if (!section) return;

    ScrollTrigger.create({
      trigger: section,
      // Active once the section crosses the middle of the viewport, both ways.
      start: 'top 50%',
      end: 'bottom 50%',
      onToggle: (self) => {
        if (self.isActive) active.add(id);
        else active.delete(id);
        paint();
      },
    });
  });
}

/* -------------------------------------------------------- scroll progress */

function initScrollProgress() {
  const bar = document.getElementById('scroll-progress-bar');
  if (!bar) return;

  ScrollTrigger.create({
    start: 0,
    end: 'max',
    onUpdate: (self) => {
      bar.style.transform = `scaleX(${self.progress})`;
    },
  });
}

/* ---------------------------------------------------------------- parallax */

/**
 * Transform-only depth cues. All three are `y`/`z` on elements that already
 * have their own compositor layer from the reveal animations, so none of this
 * touches layout.
 *
 * The whole function is inside the reduced-motion guard in
 * initScrollAnimations, so it simply never runs when motion is off.
 */
function initParallax() {
  // Headings drift slower than the page, which reads as them sitting further back.
  gsap.utils.toArray('[data-split]').forEach((heading) => {
    const section = heading.closest('section');
    if (!section) return;
    gsap.fromTo(
      heading,
      { yPercent: -6 },
      {
        yPercent: 6,
        ease: 'none',
        scrollTrigger: {
          trigger: section,
          start: 'top bottom',
          end: 'bottom top',
          scrub: 0.6,
        },
      }
    );
  });

  /* The card z-lift is NOT here — it is folded into the reveal tween in
     initCards(). Giving each card its own scrubbed trigger meant seven extra
     ScrollTriggers whose layout reads cost ~130ms of TBT between them, to
     animate the same property over the same moment the reveal already covers. */

  /* The marquee drifts against the scroll direction. Applied to the shift
     wrapper, never the track — the track carries the seamless -50% loop and
     two tweens on one transform would fight. */
  const shift = document.querySelector('[data-marquee-shift]');
  if (shift) {
    gsap.fromTo(
      shift,
      { x: 70 },
      {
        x: -70,
        ease: 'none',
        scrollTrigger: {
          trigger: document.querySelector('[data-marquee]'),
          start: 'top bottom',
          end: 'bottom top',
          scrub: 0.8,
        },
      }
    );
  }
}

/* ----------------------------------------------------------------- reveals */

function initReveals() {
  const items = gsap.utils.toArray('[data-reveal]');
  if (!items.length) return;

  gsap.set(items, { y: 30 });

  // batch() collapses many triggers into a handful of callbacks and lets
  // elements that enter together animate together.
  ScrollTrigger.batch(items, {
    start: 'top 88%',
    once: true,
    onEnter: (batch) =>
      gsap.to(batch, {
        opacity: 1,
        y: 0,
        duration: 0.9,
        ease: 'power3.out',
        stagger: 0.08,
        overwrite: true,
      }),
  });
}

/* ------------------------------------------------------------------- cards */

function initCards() {
  const cards = gsap.utils.toArray('[data-card]');
  if (!cards.length) return;

  // `z` rides along with the reveal: the grid carries `perspective` for the
  // pointer tilt, so the cards genuinely come forward in depth rather than just
  // scaling. Folding it in here keeps it to one batched trigger instead of one
  // scrubbed trigger per card.
  gsap.set(cards, { y: 36, z: -90 });

  // Batched so cards that scroll into view together animate together, rather
  // than each firing its own independent trigger.
  ScrollTrigger.batch(cards, {
    start: 'top 88%',
    once: true,
    onEnter: (batch) =>
      gsap.to(batch, {
        opacity: 1,
        y: 0,
        z: 0,
        duration: 0.85,
        ease: 'power3.out',
        stagger: 0.09,
        overwrite: true,
      }),
  });
}

/* ------------------------------------------------------------------ skills */

function initSkills() {
  gsap.utils.toArray('[data-skillgroup]').forEach((group) => {
    const skills = group.querySelectorAll('[data-skill]');
    if (!skills.length) return;

    gsap.set(skills, { y: 18 });
    gsap.to(skills, {
      opacity: 1,
      y: 0,
      duration: 0.65,
      ease: 'power2.out',
      stagger: 0.05,
      scrollTrigger: { trigger: group, start: 'top 88%', once: true },
    });
  });
}

/* ------------------------------------------------------------------- stats */

function initStats() {
  const row = document.querySelector('[data-stats]');
  if (!row) return;

  const numbers = row.querySelectorAll('[data-count-to]');

  // The markup already carries the final values, so a visitor with JS off (or
  // reduced motion, where this never runs) sees real numbers rather than zeros.
  // Zeroing happens here, immediately before the count-up animates them back.
  numbers.forEach((el) => {
    el.textContent = '0';
  });

  ScrollTrigger.create({
    trigger: row,
    start: 'top 82%',
    once: true,
    onEnter: () => {
      numbers.forEach((el, i) => {
        const to = Number(el.dataset.countTo) || 0;
        const proxy = { value: 0 };
        gsap.to(proxy, {
          value: to,
          duration: 1.2,
          delay: i * 0.08,
          ease: 'power2.out',
          onUpdate: () => {
            el.textContent = Math.round(proxy.value).toLocaleString('en-IN');
          },
          onComplete: () => {
            el.textContent = to.toLocaleString('en-IN');
          },
        });
      });
    },
  });
}

/* ------------------------------------------------------------------ public */

/**
 * @param {object}  opts
 * @param {object}  opts.sequence       the frameSequence instance
 * @param {boolean} opts.reducedMotion  skip all motion, just wire anchors
 */
export function initScrollAnimations({ sequence, reducedMotion }) {
  if (reducedMotion || !gsap || !ScrollTrigger) {
    initAnchors();
    return null;
  }

  gsap.registerPlugin(ScrollTrigger);
  initLenis();
  initAnchors();

  initHero(sequence);
  initScrollProgress();
  initSplitHeadings();
  initSectionNumbers();
  initNavActive();
  initReveals();
  initCards();
  initParallax();
  initSkills();
  initStats();

  // Fonts landing late changes text metrics, which moves every trigger point.
  if (document.fonts?.ready) {
    document.fonts.ready.then(() => ScrollTrigger.refresh());
  }

  return lenis;
}
