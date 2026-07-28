/**
 * backgroundScene.js
 *
 * The page's single WebGL layer: one renderer, one canvas, one context.
 *
 * It replaces the old contact-only scene. Rather than mounting a canvas inside
 * the contact section, a fixed full-viewport canvas sits behind all content and
 * carries two things:
 *
 *   - `dust`   three depth layers of drifting particles that parallax against
 *              scroll, faded in once ABOUT is in view and never visible over
 *              the hero
 *   - `shell`  the original contact particle field, which fades up as the end
 *              of the page approaches so contact keeps its moment
 *
 * Both live in the same scene so there is exactly one WebGL context. A second
 * context on a page like this is a real crash risk on mobile Safari, which caps
 * live contexts aggressively and discards the oldest.
 *
 * The caller is responsible for not invoking this on mobile or under
 * prefers-reduced-motion — see the note in main.js about why mobile is excluded.
 */

import {
  Scene,
  PerspectiveCamera,
  WebGLRenderer,
  BufferGeometry,
  BufferAttribute,
  PointsMaterial,
  Points,
  Group,
  CanvasTexture,
} from 'three';

/** Three depth bands. Nearer bands are sparser and move more — that is the parallax. */
const LAYERS = [
  { count: 170, spread: 90, depth: [-40, 10], size: 0.9, drift: 1.0, opacity: 0.30 },
  { count: 200, spread: 140, depth: [-110, -40], size: 0.7, drift: 0.55, opacity: 0.22 },
  { count: 170, spread: 200, depth: [-200, -110], size: 0.55, drift: 0.25, opacity: 0.15 },
];

const SHELL_COUNT = 220;
const SHELL_RADIUS = 30;

/**
 * The brief allows up to 1.5. This layer is faint dust at =<0.3 opacity, where
 * the extra sample density buys nothing visible but costs 2.25x the fill — and
 * fill rate is what this layer spends its budget on. 1.0 it is.
 */
const MAX_DPR = 1;

/** How hard the scroll-linked camera push eases toward its target. */
const SCROLL_EASE = 0.06;

function makeDotTexture() {
  const size = 32;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.35, 'rgba(255,255,255,0.55)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  return new CanvasTexture(c);
}

export function initBackgroundScene() {
  const host = document.getElementById('bg-canvas');
  if (!host) return null;

  const renderer = new WebGLRenderer({
    alpha: true,
    antialias: false,
    powerPreference: 'low-power',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_DPR));
  renderer.setClearColor(0x000000, 0);

  const scene = new Scene();
  const camera = new PerspectiveCamera(58, 1, 0.1, 600);
  camera.position.z = 60;

  const dot = makeDotTexture();
  const disposables = [];

  /* ------------------------------------------------------------- dust */

  const dust = new Group();
  const bands = [];

  for (const spec of LAYERS) {
    const positions = new Float32Array(spec.count * 3);
    for (let i = 0; i < spec.count; i += 1) {
      positions[i * 3] = (Math.random() - 0.5) * spec.spread * 2;
      positions[i * 3 + 1] = (Math.random() - 0.5) * spec.spread;
      positions[i * 3 + 2] = spec.depth[0] + Math.random() * (spec.depth[1] - spec.depth[0]);
    }

    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(positions, 3));

    const material = new PointsMaterial({
      color: 0xf5f5f5,
      map: dot,
      alphaMap: dot,
      size: spec.size,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });

    const points = new Points(geometry, material);
    dust.add(points);
    bands.push({ points, material, spec });
    disposables.push(geometry, material);
  }
  scene.add(dust);

  /* ------------------------------------------------------------ shell */

  const shellPositions = new Float32Array(SHELL_COUNT * 3);
  for (let i = 0; i < SHELL_COUNT; i += 1) {
    const theta = Math.random() * Math.PI * 2;
    const phi = Math.acos(2 * Math.random() - 1);
    const r = SHELL_RADIUS * (0.55 + Math.random() * 0.45);
    shellPositions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
    shellPositions[i * 3 + 1] = r * Math.sin(phi) * Math.sin(theta) * 0.75;
    shellPositions[i * 3 + 2] = r * Math.cos(phi);
  }
  const shellGeo = new BufferGeometry();
  shellGeo.setAttribute('position', new BufferAttribute(shellPositions, 3));
  const shellMat = new PointsMaterial({
    color: 0xf5f5f5,
    map: dot,
    alphaMap: dot,
    size: 1.5,
    sizeAttenuation: true,
    transparent: true,
    opacity: 0,
    depthWrite: false,
  });
  const shell = new Points(shellGeo, shellMat);
  shell.position.z = -10;
  scene.add(shell);
  disposables.push(shellGeo, shellMat);

  host.appendChild(renderer.domElement);
  host.dataset.three = 'true';

  /* ---------------------------------------------------------- sizing */

  let resizeTimer = 0;
  let heroEnd = 0;

  function measure() {
    const hero = document.getElementById('hero');
    heroEnd = hero ? hero.offsetTop + hero.offsetHeight : window.innerHeight;
  }

  function resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_DPR));
    renderer.setSize(w, h, false);
    measure();
  }

  function onResize() {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(resize, 150);
  }

  resize();
  window.addEventListener('resize', onResize, { passive: true });

  /* ------------------------------------------------------------ loop */

  let rafId = 0;
  let running = false;
  let last = 0;
  let easedScroll = 0;
  let visible = 0; // 0..1, drives the whole layer's opacity
  let wasHidden = false;

  function frame(now) {
    if (!running) return;
    rafId = requestAnimationFrame(frame);

    const dt = last ? Math.min(now - last, 100) : 16;
    last = now;

    const y = window.scrollY;
    const vh = window.innerHeight;

    /* Fade in over one viewport once the hero has handed off. `heroEnd` is the
       bottom of the hero, so nothing is ever drawn behind the frame sequence. */
    const target = Math.max(0, Math.min(1, (y - (heroEnd - vh * 0.35)) / (vh * 0.6)));
    visible += (target - visible) * 0.08;

    /* Nothing to draw while the hero owns the screen. Without this the layer
       still cleared and drew a full viewport every frame at opacity 0 for the
       whole 1.75-viewport hero — pure fill-rate waste behind an opaque canvas.
       One cleared frame on the way down so nothing is left on screen. */
    if (visible < 0.004) {
      if (!wasHidden) {
        renderer.clear();
        wasHidden = true;
      }
      return;
    }
    wasHidden = false;

    /* Scroll-linked depth. The camera eases toward a scroll-derived position so
       the layers separate as you move, rather than sitting in an idle loop. */
    const progress = y / Math.max(1, document.documentElement.scrollHeight - vh);
    easedScroll += (progress - easedScroll) * SCROLL_EASE;

    camera.position.z = 60 - easedScroll * 26;
    camera.position.y = easedScroll * 14;

    bands.forEach(({ points, material, spec }, i) => {
      points.rotation.z += 0.000004 * dt * spec.drift;
      points.position.y = -easedScroll * 90 * spec.drift;
      points.position.x = Math.sin(easedScroll * 3.1 + i) * 6 * spec.drift;
      material.opacity = spec.opacity * visible;
    });

    // Shell arrives with the end of the page.
    const shellIn = Math.max(0, Math.min(1, (easedScroll - 0.62) / 0.22));
    shellMat.opacity = 0.3 * shellIn * visible;
    shell.rotation.y += 0.000025 * dt;
    shell.rotation.x += 0.00001 * dt;

    renderer.render(scene, camera);
  }

  function play() {
    if (running) return;
    running = true;
    last = 0;
    rafId = requestAnimationFrame(frame);
  }
  function pause() {
    running = false;
    cancelAnimationFrame(rafId);
  }

  /* The canvas is fixed and full-viewport, so it is always "intersecting".
     Observe #main instead — that is what actually leaves the viewport, and it
     is the honest signal for whether there is anything to draw behind. */
  const observer = new IntersectionObserver(
    (entries) => entries.forEach((e) => (e.isIntersecting ? play() : pause())),
    { threshold: 0 }
  );
  const main = document.getElementById('main');
  if (main) observer.observe(main);
  else play();

  const onVisibility = () => (document.hidden ? pause() : play());
  document.addEventListener('visibilitychange', onVisibility);

  return {
    destroy() {
      pause();
      observer.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('resize', onResize);
      window.clearTimeout(resizeTimer);
      disposables.forEach((d) => d.dispose());
      dot.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode) {
        renderer.domElement.parentNode.removeChild(renderer.domElement);
      }
      delete host.dataset.three;
    },
  };
}
